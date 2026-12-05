import React, { useMemo, useState } from "react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { toast } from "sonner";
import {
  Archive,
  CheckCircle2,
  Edit3,
  FilePlus2,
  History,
  Send,
  ShieldCheck,
  UserCog,
} from "lucide-react";
import { ruangBelajarClient } from "@/lib/ruangBelajar/ruangBelajarClient";
import type {
  CmsAssignedRole,
  ContentWorkflowStatus,
  LearningAgeGroup,
  LearningContentRecord,
  LearningDifficulty,
  LearningPillar,
  ReligiousVerificationLevel,
  RuangBelajarActor,
  RuangBelajarStore,
} from "@/lib/ruangBelajar/types";

interface RuangBelajarCmsViewProps {
  store: RuangBelajarStore;
  actor: RuangBelajarActor;
  onStoreUpdated: (next: RuangBelajarStore) => void;
}

export function RuangBelajarCmsView({ store, actor, onStoreUpdated }: RuangBelajarCmsViewProps) {
  const [statusFilter, setStatusFilter] = useState<"ALL" | ContentWorkflowStatus>("ALL");
  const [editingId, setEditingId] = useState<string | undefined>(undefined);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [pillar, setPillar] = useState<LearningPillar>("ilmu_islami");
  const [categoryId, setCategoryId] = useState("cat-islam-aqidah");
  const [subType, setSubType] = useState<LearningContentRecord["subType"]>("article");
  const [ageGroup, setAgeGroup] = useState<LearningAgeGroup>("semua");
  const [difficulty, setDifficulty] = useState<LearningDifficulty>("pemula");
  const [bodyMarkdown, setBodyMarkdown] = useState("");
  const [durationMinutes, setDurationMinutes] = useState(12);
  const [isReligiousContent, setIsReligiousContent] = useState(true);
  const [religiousLevel, setReligiousLevel] = useState<ReligiousVerificationLevel>("sumber_kuat");
  const [sourceCitation, setSourceCitation] = useState("");
  const [sourceQuran, setSourceQuran] = useState("");
  const [sourceHadis, setSourceHadis] = useState("");
  const [rightsInfo, setRightsInfo] = useState("Konten kurasi internal PPG Magtim.");
  const [changeSummary, setChangeSummary] = useState("");

  // Decision / review note state
  const [decisionNote, setDecisionNote] = useState(
    "Telah diperiksa kesesuaian materi dan sumber rujukan.",
  );
  const [selectedVersionsId, setSelectedVersionsId] = useState<string | null>(null);

  // Role assignment state
  const [roleUsername, setRoleUsername] = useState("");
  const [roleValue, setRoleValue] = useState<CmsAssignedRole>("editor");

  const filteredContents = useMemo(
    () => store.contents.filter((c) => statusFilter === "ALL" || c.status === statusFilter),
    [store.contents, statusFilter],
  );

  const loadForEdit = (c: LearningContentRecord) => {
    setEditingId(c.id);
    setTitle(c.title);
    setDescription(c.description);
    setPillar(c.pillar);
    setCategoryId(c.categoryId);
    setSubType(c.subType);
    setAgeGroup(c.ageGroup);
    setDifficulty(c.difficulty);
    setBodyMarkdown(c.bodyMarkdown);
    setDurationMinutes(c.durationMinutes);
    setIsReligiousContent(c.isReligiousContent);
    setReligiousLevel(c.religiousVerificationLevel);
    setSourceCitation(c.sources[0]?.citationTitle || "");
    setSourceQuran(c.sources[0]?.quranSurahAyat || "");
    setSourceHadis(c.sources[0]?.hadisNarratorAndQuality || "");
    setRightsInfo(c.rightsInfo);
    setChangeSummary(`Revisi v${c.currentVersion + 1}`);
  };

  const resetForm = () => {
    setEditingId(undefined);
    setTitle("");
    setDescription("");
    setBodyMarkdown("");
    setSourceCitation("");
    setSourceQuran("");
    setSourceHadis("");
    setChangeSummary("");
  };

  const handleSaveDraft = async (e: React.FormEvent) => {
    e.preventDefault();
    const sources =
      sourceCitation.trim() || sourceQuran.trim() || sourceHadis.trim()
        ? [
            {
              id: "src-1",
              contentId: editingId || "",
              sourceType: sourceQuran.trim()
                ? ("quran" as const)
                : sourceHadis.trim()
                  ? ("hadis" as const)
                  : ("referensi_umum" as const),
              citationTitle: sourceCitation.trim() || "Referensi Materi PPG Magtim",
              quranSurahAyat: sourceQuran.trim(),
              hadisNarratorAndQuality: sourceHadis.trim(),
              reliabilityNote: "Dicantumkan oleh penyusun untuk pemeriksaan reviewer.",
              url: "",
            },
          ]
        : [];

    const res = await ruangBelajarClient.cmsUpsertContent({
      id: editingId,
      title,
      description,
      pillar,
      categoryId,
      subType,
      ageGroup,
      difficulty,
      bodyMarkdown,
      durationMinutes,
      isReligiousContent,
      religiousVerificationLevel: isReligiousContent ? religiousLevel : "none",
      rightsInfo,
      sources,
      changeSummary: changeSummary || "Pembuatan/pembaruan draft",
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menyimpan draft materi.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success("Materi tersimpan ke alur kurasi (Draft/Review) dengan pencatatan versi.");
    resetForm();
  };

  const handleTransition = async (contentId: string, targetStatus: ContentWorkflowStatus) => {
    const res = await ruangBelajarClient.cmsTransitionStatus({
      contentId,
      targetStatus,
      decisionNote: decisionNote.trim() || `Status diubah menjadi ${targetStatus}`,
      religiousCheckPassed: true,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal mengubah status konten.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success(`Status konten berhasil diubah ke ${targetStatus}.`);
  };

  const handleAssignRole = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roleUsername.trim()) return;
    const res = await ruangBelajarClient.cmsAssignRole({
      targetUsername: roleUsername.trim(),
      cmsRole: roleValue,
    });
    if (!res.ok) {
      toast.error(res.error || "Gagal menetapkan peran CMS.");
      return;
    }
    if (res.store) onStoreUpdated(res.store);
    toast.success(`Peran ${roleValue} ditetapkan untuk ${roleUsername.trim()}.`);
    setRoleUsername("");
  };

  const selectedVersions = useMemo(
    () =>
      selectedVersionsId
        ? store.contentVersions.filter((v) => v.contentId === selectedVersionsId)
        : [],
    [selectedVersionsId, store.contentVersions],
  );

  return (
    <div className="space-y-4">
      <Card className="rounded-2xl border-slate-200 bg-slate-900 text-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-bold text-emerald-300 uppercase">
              CURATED CONTENT WORKFLOW (Draft → Review → Approved → Published → Archived)
            </div>
            <h3 className="text-base font-black mt-0.5">
              CMS Pengelolaan Konten Ruang Belajar Mubaligh
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Materi tidak langsung tayang setelah diunggah. Admin Daerah / Superadmin memegang
              otorisasi publikasi final, sedangkan materi agama wajib mencantumkan sumber
              terverifikasi.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5 text-[11px]">
            <Badge className="bg-slate-800 text-slate-200">Total: {store.contents.length}</Badge>
            <Badge className="bg-amber-500 text-slate-950">
              Draft/Review:{" "}
              {store.contents.filter((c) => c.status === "Draft" || c.status === "Review").length}
            </Badge>
            <Badge className="bg-emerald-500 text-slate-950">
              Published: {store.contents.filter((c) => c.status === "Published").length}
            </Badge>
          </div>
        </div>
      </Card>

      {/* Form Buat / Edit Draft Materi */}
      {actor.canCreateDraft && (
        <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
          <div className="flex items-center justify-between">
            <div className="text-xs font-black text-slate-900 flex items-center gap-1.5">
              <FilePlus2 className="w-4 h-4 text-emerald-600" />
              {editingId ? "Edit Materi (Mencatat Versi Baru)" : "Buat Draft Materi Baru"}
            </div>
            {editingId && (
              <Button size="sm" variant="outline" onClick={resetForm} className="text-xs h-7">
                Batal Edit
              </Button>
            )}
          </div>
          <form
            onSubmit={handleSaveDraft}
            className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs"
          >
            <div className="md:col-span-2">
              <label className="block font-bold mb-1">Judul Materi *</label>
              <input
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Contoh: Kisah Kejujuran Sahabat Salman Al-Farisi RA"
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div>
              <label className="block font-bold mb-1">Pilar Pembelajaran</label>
              <select
                value={pillar}
                onChange={(e) => setPillar(e.target.value as LearningPillar)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
              >
                <option value="bcm">Akademi BCM</option>
                <option value="ilmu_islami">Akademi Ilmu Islami</option>
                <option value="upgrade_skill">Upgrade Skill</option>
                <option value="wirausaha">Akademi Wirausaha</option>
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">Kategori</label>
              <select
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full rounded-xl border border-slate-300 px-3 py-2 bg-white"
              >
                {store.categories.map((cat) => (
                  <option key={cat.id} value={cat.id}>
                    {cat.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block font-bold mb-1">Sasaran Usia & Tingkat</label>
              <div className="grid grid-cols-2 gap-2">
                <select
                  value={ageGroup}
                  onChange={(e) => setAgeGroup(e.target.value as LearningAgeGroup)}
                  className="rounded-xl border border-slate-300 px-2 py-2 bg-white"
                >
                  <option value="caberawit">Caberawit</option>
                  <option value="pra_remaja">Pra Remaja</option>
                  <option value="muda_mudi">Muda-mudi</option>
                  <option value="mt_ms">MT / MS</option>
                  <option value="pengurus">Pengurus</option>
                  <option value="semua">Semua Usia</option>
                </select>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as LearningDifficulty)}
                  className="rounded-xl border border-slate-300 px-2 py-2 bg-white"
                >
                  <option value="pemula">Pemula</option>
                  <option value="menengah">Menengah</option>
                  <option value="lanjut">Lanjut</option>
                </select>
              </div>
            </div>
            <div>
              <label className="block font-bold mb-1">Durasi (menit) & Hak Pakai</label>
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="number"
                  min={1}
                  max={180}
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="rounded-xl border border-slate-300 px-2 py-2"
                />
                <input
                  value={rightsInfo}
                  onChange={(e) => setRightsInfo(e.target.value)}
                  placeholder="Hak penggunaan"
                  className="rounded-xl border border-slate-300 px-2 py-2"
                />
              </div>
            </div>
            <div className="md:col-span-3">
              <label className="block font-bold mb-1">Ringkasan Deskripsi *</label>
              <input
                required
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Ringkasan singkat materi & tujuan pembelajaran..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <div className="md:col-span-3">
              <label className="block font-bold mb-1">Isi Materi Lengkap *</label>
              <textarea
                required
                rows={4}
                value={bodyMarkdown}
                onChange={(e) => setBodyMarkdown(e.target.value)}
                placeholder="Tulis naskah materi yang jelas, terstruktur, dan mudah dipahami..."
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>

            {/* Religious Validation Section */}
            <div className="md:col-span-3 p-3 rounded-xl bg-emerald-50/70 border border-emerald-200 grid grid-cols-1 md:grid-cols-4 gap-2.5">
              <label className="flex items-center gap-2 font-bold text-emerald-950 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isReligiousContent}
                  onChange={(e) => setIsReligiousContent(e.target.checked)}
                />
                Materi Agama (Wajib Sumber)
              </label>
              <select
                value={religiousLevel}
                onChange={(e) => setReligiousLevel(e.target.value as ReligiousVerificationLevel)}
                className="rounded-xl border border-emerald-300 px-2.5 py-1.5 bg-white"
              >
                <option value="sumber_kuat">Sumber Kuat (Qur'an / Hadis Shahih)</option>
                <option value="riwayat_diperselisihkan">Riwayat Diperselisihkan</option>
                <option value="cerita_populer_belum_verifikasi">
                  Cerita Populer Belum Verifikasi
                </option>
              </select>
              <input
                value={sourceQuran}
                onChange={(e) => setSourceQuran(e.target.value)}
                placeholder="Surah & Ayat (mis: QS. Luqman: 14)"
                className="rounded-xl border border-emerald-300 px-2.5 py-1.5 bg-white"
              />
              <input
                value={sourceHadis || sourceCitation}
                onChange={(e) => {
                  setSourceHadis(e.target.value);
                  setSourceCitation(e.target.value);
                }}
                placeholder="Referensi Hadis / Kitab / Modul"
                className="rounded-xl border border-emerald-300 px-2.5 py-1.5 bg-white"
              />
            </div>

            <div className="md:col-span-2">
              <input
                value={changeSummary}
                onChange={(e) => setChangeSummary(e.target.value)}
                placeholder="Catatan versi / perubahan (opsional)"
                className="w-full rounded-xl border border-slate-300 px-3 py-2"
              />
            </div>
            <Button type="submit" className="bg-emerald-600 hover:bg-emerald-700 font-bold">
              Simpan sebagai Draft
            </Button>
          </form>
        </Card>
      )}

      {/* Antrean Kurasi & Workflow Status */}
      <Card className="rounded-2xl border-slate-200 p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(["ALL", "Draft", "Review", "Approved", "Published", "Archived"] as const).map(
              (st) => (
                <button
                  key={st}
                  type="button"
                  onClick={() => setStatusFilter(st)}
                  className={`px-2.5 py-1 rounded-lg text-xs font-bold cursor-pointer ${
                    statusFilter === st
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {st}
                </button>
              ),
            )}
          </div>
          <input
            value={decisionNote}
            onChange={(e) => setDecisionNote(e.target.value)}
            placeholder="Catatan review / publikasi..."
            className="rounded-xl border border-slate-300 px-3 py-1.5 text-xs w-full sm:w-72"
          />
        </div>

        <div className="divide-y divide-slate-100">
          {filteredContents.map((c) => (
            <div
              key={c.id}
              className="py-3 flex flex-wrap items-start justify-between gap-3 text-xs"
            >
              <div className="space-y-1 max-w-2xl">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    className={
                      c.status === "Published"
                        ? "bg-emerald-100 text-emerald-900"
                        : c.status === "Approved"
                          ? "bg-sky-100 text-sky-900"
                          : c.status === "Review"
                            ? "bg-amber-100 text-amber-900"
                            : "bg-slate-100 text-slate-800"
                    }
                  >
                    {c.status} (v{c.currentVersion})
                  </Badge>
                  <span className="font-black text-slate-900">{c.title}</span>
                  {c.isReligiousContent && (
                    <Badge
                      variant="outline"
                      className="text-[10px] border-emerald-300 text-emerald-800"
                    >
                      <ShieldCheck className="w-3 h-3 mr-1" /> {c.religiousVerificationLevel}
                    </Badge>
                  )}
                </div>
                <div className="text-slate-600">{c.description}</div>
                <div className="text-[11px] text-slate-500">
                  Pilar: <strong>{c.pillar}</strong> • Penulis: {c.authorUsername} • Sumber:{" "}
                  {c.sources.length}
                </div>
              </div>

              <div className="flex flex-wrap gap-1.5 shrink-0">
                {actor.canCreateDraft && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => loadForEdit(c)}
                  >
                    <Edit3 className="w-3 h-3 mr-1" /> Edit
                  </Button>
                )}
                {c.status === "Draft" && actor.canCreateDraft && (
                  <Button
                    size="sm"
                    className="h-7 text-[11px] bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold"
                    onClick={() => handleTransition(c.id, "Review")}
                  >
                    <Send className="w-3 h-3 mr-1" /> Ajukan Review
                  </Button>
                )}
                {c.status === "Review" && actor.canReviewContent && (
                  <>
                    <Button
                      size="sm"
                      className="h-7 text-[11px] bg-sky-600 hover:bg-sky-700"
                      onClick={() => handleTransition(c.id, "Approved")}
                    >
                      <CheckCircle2 className="w-3 h-3 mr-1" /> Setujui (Approve)
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="h-7 text-[11px]"
                      onClick={() => handleTransition(c.id, "Draft")}
                    >
                      Kembalikan ke Draft
                    </Button>
                  </>
                )}
                {c.status === "Approved" && actor.canPublishContent && (
                  <Button
                    size="sm"
                    className="h-7 text-[11px] bg-emerald-600 hover:bg-emerald-700"
                    onClick={() => handleTransition(c.id, "Published")}
                  >
                    Terbitkan (Publish)
                  </Button>
                )}
                {c.status === "Published" && actor.canPublishContent && (
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-7 text-[11px]"
                    onClick={() => handleTransition(c.id, "Archived")}
                  >
                    <Archive className="w-3 h-3 mr-1" /> Arsipkan
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="ghost"
                  className="h-7 text-[11px]"
                  onClick={() => setSelectedVersionsId(selectedVersionsId === c.id ? null : c.id)}
                >
                  <History className="w-3 h-3 mr-1" /> Versi
                </Button>
              </div>
            </div>
          ))}
        </div>

        {selectedVersionsId && (
          <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-1.5">
            <div className="font-black text-slate-900">
              Riwayat Versi Konten ({selectedVersions.length})
            </div>
            {selectedVersions.map((v) => (
              <div
                key={v.id}
                className="flex items-center justify-between text-[11px] text-slate-600"
              >
                <span>
                  <strong>v{v.versionNumber}</strong> — {v.changeSummary} (oleh {v.changedBy})
                </span>
                <span>{v.createdAt.slice(0, 10)}</span>
              </div>
            ))}
          </div>
        )}
      </Card>

      {/* Penetapan Editor / Reviewer (Khusus Admin Daerah & Superadmin) */}
      {actor.canAssignCmsRoles && (
        <Card className="rounded-2xl border-slate-200 p-4 space-y-2.5 text-xs">
          <div className="font-black text-slate-900 flex items-center gap-1.5">
            <UserCog className="w-4 h-4 text-indigo-600" /> Penugasan Editor & Reviewer (Admin
            Daerah / Superadmin)
          </div>
          <form onSubmit={handleAssignRole} className="flex flex-wrap gap-2 items-center">
            <input
              value={roleUsername}
              onChange={(e) => setRoleUsername(e.target.value)}
              placeholder="Username petugas (mis: mubalighkaras1)"
              className="rounded-xl border border-slate-300 px-3 py-1.5 flex-1 min-w-[200px]"
            />
            <select
              value={roleValue}
              onChange={(e) => setRoleValue(e.target.value as CmsAssignedRole)}
              className="rounded-xl border border-slate-300 px-3 py-1.5 bg-white"
            >
              <option value="editor">Editor (Buat & Edit Draft)</option>
              <option value="reviewer">Reviewer (Periksa Materi & Agama)</option>
              <option value="publisher">Publisher (Terbitkan Konten)</option>
            </select>
            <Button type="submit" size="sm" className="bg-slate-900 hover:bg-slate-800">
              Tetapkan Peran
            </Button>
          </form>
          <div className="flex flex-wrap gap-1.5">
            {Object.entries(store.cmsRoles).map(([u, r]) => (
              <Badge key={u} variant="outline" className="text-[11px]">
                {u}: <strong>{r}</strong>
              </Badge>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
